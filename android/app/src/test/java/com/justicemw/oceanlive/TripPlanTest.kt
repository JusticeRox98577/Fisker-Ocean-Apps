package com.justicemw.oceanlive

import com.justicemw.oceanlive.car.AlongCharger
import com.justicemw.oceanlive.car.Place
import com.justicemw.oceanlive.car.RouteProfile
import com.justicemw.oceanlive.car.TripError
import com.justicemw.oceanlive.car.TripPlan
import com.justicemw.oceanlive.car.TripStatus
import com.justicemw.oceanlive.car.TripStop
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class TripPlanTest {
    private fun charger(id: String, km: Double, usable: Boolean = true, kw: Double? = 150.0) =
        AlongCharger(id, "Charger $id", null, 46.0 + km / 100, -118.0, kw, kw ?: 50.0, km, 0.4, usable)

    private val a = charger("node/1", 40.0)
    private val b = charger("node/2", 90.0)
    private val c = charger("way/3", 140.0)
    private val d = charger("ocm/4", 190.0)
    private val e = charger("relation/5", 240.0)
    private val f = charger("node/6", 290.0)

    private fun ok(ch: TripPlan.Change) = (ch as TripPlan.Change.Ok).stops

    @Test fun polylineMatchesTheWebPagesEncoder() {
        // made by hardware/public/plan/lib/polyline6.js encode()
        val pts = TripPlan.decodePolyline6("c}fcxAf}ao~E{{_Ev}mxBf{m|xC_qsubO")
        assertEquals(3, pts.size)
        assertEquals(46.731234, pts[0].first, 1e-9)
        assertEquals(-117.179876, pts[0].second, 1e-9)
        assertEquals(46.83, pts[1].first, 1e-9)
        assertEquals(-119.17, pts[1].second, 1e-9)
        assertEquals(-33.86882, pts[2].first, 1e-9)
        assertEquals(151.209296, pts[2].second, 1e-9)
    }

    @Test fun polylineStopsAtBadInput() {
        assertTrue(TripPlan.decodePolyline6("").isEmpty())
        // a cut-off value (continuation bit set, then nothing) and a character below '?'
        assertEquals(1, TripPlan.decodePolyline6("c}fcxAf}ao~E{{").size)
        assertTrue(TripPlan.decodePolyline6(" !").isEmpty())
    }

    @Test fun thinKeepsTheEnds() {
        val pts = (0 until 10_001).map { it.toDouble() to 0.0 }
        val t = TripPlan.thin(pts, 2000)
        assertTrue(t.size <= 2001)
        assertEquals(pts.first(), t.first())
        assertEquals(pts.last(), t.last())
    }

    @Test fun stopsStayInDrivingOrderAndCapAtFive() {
        var stops = ok(TripPlan.addStop(emptyList(), c))
        stops = ok(TripPlan.addStop(stops, a))
        assertEquals(listOf("node/1", "way/3"), stops.map { it.chargerId })
        stops = ok(TripPlan.addStop(stops, e))
        stops = ok(TripPlan.addStop(stops, b))
        stops = ok(TripPlan.addStop(stops, d))
        assertEquals(5, stops.size)
        assertEquals(listOf(40.0, 90.0, 140.0, 190.0, 240.0), stops.map { it.kmFromStart })
        assertEquals(TripPlan.Change.Refused(TripPlan.Why.TooMany), TripPlan.addStop(stops, f))
        assertEquals(TripPlan.Change.Refused(TripPlan.Why.AlreadyStop), TripPlan.addStop(stops.take(2), a))
        assertEquals(3, TripPlan.stopNumber(stops, c))
        assertEquals(0, TripPlan.stopNumber(stops, f))
    }

    @Test fun swapAndRemove() {
        val stops = ok(TripPlan.addStop(ok(TripPlan.addStop(emptyList(), a)), c))
        val swapped = ok(TripPlan.swapStop(stops, 0, d))
        // the new charger goes to its place along the route
        assertEquals(listOf("way/3", "ocm/4"), swapped.map { it.chargerId })
        assertEquals(TripPlan.Change.Refused(TripPlan.Why.AlreadyStop), TripPlan.swapStop(stops, 0, c))
        // swapping a stop for itself is fine
        assertTrue(TripPlan.swapStop(stops, 1, c) is TripPlan.Change.Ok)
        assertEquals(TripPlan.Change.Refused(TripPlan.Why.Gone), TripPlan.swapStop(stops, 5, b))
        assertEquals(listOf("way/3"), ok(TripPlan.removeStop(stops, 0)).map { it.chargerId })
        assertEquals(TripPlan.Change.Refused(TripPlan.Why.Gone), TripPlan.removeStop(stops, 2))
        assertTrue(TripPlan.sameStops(stops, stops.toList()))
        assertFalse(TripPlan.sameStops(stops, swapped))
    }

    @Test fun asStopClearsTheEstimatesAndBadIds() {
        val s = TripPlan.asStop(AlongCharger("osm:node/1", "", null, 1.0, 2.0, null, 62.5, 10.0, 0.0, false))
        assertNull(s.chargerId)
        assertEquals("Charger", s.name)
        assertEquals(62.5, s.kw!!, 0.0)
        assertNull(s.estArrivePct)
    }

    @Test fun chargerRowsHideSlowOnesButNotStops() {
        val slow = charger("node/9", 100.0, usable = false, kw = null)
        val stops = ok(TripPlan.addStop(emptyList(), slow))
        assertEquals(listOf(a, slow), TripPlan.chargerRows(listOf(a, slow), stops, fastOnly = true).map { it.first })
        assertEquals(listOf(a), TripPlan.chargerRows(listOf(a, slow), emptyList(), fastOnly = true).map { it.first })
        assertEquals(1, TripPlan.chargerRows(listOf(a, slow), stops, fastOnly = false)[1].second)
    }

    private val from = Place("Pullman, WA", 46.73, -117.18)
    private val to = Place("Othello, Adams County", 46.83, -119.17)

    @Test fun suggestBody() {
        val sug = TripPlan.suggestBody(from, to, RouteProfile.Eco, 150, -3, null)
        assertEquals("eco", sug.getString("profile"))
        assertEquals(100, sug.getInt("start_soc_pct"))
        assertEquals(0, sug.getInt("reserve_pct"))
        assertTrue(sug.getBoolean("include_chargers"))
        assertFalse(sug.has("stops"))
        assertEquals(46.73, sug.getJSONObject("origin").getDouble("lat"), 0.0)

        val stops = ok(TripPlan.addStop(ok(TripPlan.addStop(emptyList(), c)), a))
        val through = TripPlan.suggestBody(from, to, RouteProfile.Fastest, 80, 15, stops)
        assertEquals("fastest", through.getString("profile"))
        assertFalse(through.getBoolean("include_chargers"))
        val arr = through.getJSONArray("stops")
        assertEquals("node/1", arr.getJSONObject(0).getString("charger_id"))
        assertEquals("way/3", arr.getJSONObject(1).getString("charger_id"))
        assertTrue(TripPlan.suggestBody(from, to, RouteProfile.Fastest, 80, 15, stops, includeChargers = true).getBoolean("include_chargers"))
    }

    @Test fun buildTripIsTripJsonV1() {
        val stop = TripStop("node/1", "Big\u202Eone\u0007 charger", 46.5, -118.0, 149.6, 84.26, estArrivePct = 22, estChargeToPct = 5, estChargeMin = 18)
        val t = TripPlan.buildTrip(from, to, RouteProfile.Fastest, listOf(stop), 72, 10, 180.44, 151.6)
        assertEquals(1, t.getInt("v"))
        assertEquals("Pullman to Othello", t.getString("name"))
        assertEquals("fastest", t.getString("profile"))
        assertEquals(72, t.getInt("start_soc_pct"))
        assertEquals(10, t.getInt("reserve_pct"))
        assertEquals(180.4, t.getJSONObject("planned").getDouble("km"), 0.0)
        assertEquals(152, t.getJSONObject("planned").getInt("min"))
        val s = t.getJSONArray("stops").getJSONObject(0)
        assertEquals("Big one charger", s.getString("name"))
        assertEquals(150, s.getInt("kw"))
        assertEquals(84.3, s.getDouble("km_from_start"), 0.0)
        assertEquals(22, s.getInt("est_arrive_pct"))
        assertEquals(10, s.getInt("est_charge_to_pct"))
        // no charge-to setting: the car decides
        assertFalse(s.has("charge_to_pct"))
        assertFalse(s.has("est_charge_min"))
        // exactly the keys validateTrip keeps
        assertEquals(setOf("v", "name", "origin", "destination", "profile", "stops", "start_soc_pct", "reserve_pct", "planned"), t.keys().asSequence().toSet())
    }

    @Test fun buildTripFromMyLocationAndWithoutPlan() {
        val mine = Place("My location", 46.7, -117.2, mine = true)
        val t = TripPlan.buildTrip(mine, to, RouteProfile.Eco, emptyList(), null, null, null, null)
        assertEquals("To Othello", t.getString("name"))
        assertEquals("My location", t.getJSONObject("origin").getString("name"))
        assertTrue(t.isNull("planned"))
        assertTrue(t.isNull("start_soc_pct"))
        assertEquals(0, t.getJSONArray("stops").length())
        assertTrue(TripPlan.buildTrip(null, to, RouteProfile.Eco, emptyList(), null, null, null, null).isNull("origin"))
    }

    @Test fun aTripWithTooManyStopsIsNeverCutShort() {
        val six = listOf(a, b, c, d, e, f).map { TripStop(it.chargerId, it.name, it.lat, it.lon, it.kw, it.kmFromStart, null, null, null) }
        val to = Place("Othello", 46.83, -119.17)
        assertEquals(5, TripPlan.buildTrip(null, to, RouteProfile.Eco, six.take(5), null, null, null, null).getJSONArray("stops").length())
        assertThrows(IllegalArgumentException::class.java) { TripPlan.buildTrip(null, to, RouteProfile.Eco, six, null, null, null, null) }
        assertThrows(IllegalArgumentException::class.java) { TripPlan.suggestBody(to, to, RouteProfile.Eco, 80, 15, six) }
    }

    @Test fun namesAreCleanedAndCut() {
        assertEquals("a b", TripPlan.cleanName(" a\u0000\u200B  b ", "x"))
        assertEquals("x", TripPlan.cleanName("\u202E\u2066", "x"))
        assertEquals(TripPlan.MAX_NAME, TripPlan.cleanName("é".repeat(300), "x").length)
        // emoji (two chars each) are counted as one and never split
        val cut = TripPlan.cleanName("\uD83D\uDE97".repeat(130), "x")
        assertEquals(TripPlan.MAX_NAME, cut.codePointCount(0, cut.length))
    }

    @Test fun readsTheSuggesterAnswer() {
        val json = JSONObject(
            """{"profile":"eco","profile_used":"fastest","route":{"km":231.4,"min":152,"polyline":"c}fcxAf}ao~E","legs":[]},
            "feasible":false,"est_arrival_pct":8,"est_charge_min":22,"est_total_min":180,
            "stops":[{"name":"Stop A","lat":46.9,"lon":-118.4,"charger_id":"node/7","kw":150,"km_from_start":120.5,"est_arrive_pct":21,"est_charge_to_pct":64,"est_charge_min":22}],
            "chargers":[{"charger_id":"node/7","name":"Stop A","operator":"Op","lat":46.9,"lon":-118.4,"kw":150,"planned_kw":150,"km_from_start":120.5,"off_route_km":0.3,"usable":true},
                        {"charger_id":"ocm/8","name":"Slow","operator":null,"lat":46.95,"lon":-118.5,"kw":null,"planned_kw":50,"km_from_start":130,"off_route_km":2.1,"usable":false},
                        {"name":"No position"}],
            "notes":["Eco was much slower, so this is the fastest route.",""],"partial":true}""",
        )
        val s = TripPlan.parseSuggestion(json)!!
        assertEquals(RouteProfile.Fastest, s.profileUsed)
        assertEquals(231.4, s.routeKm, 0.0)
        assertFalse(s.feasible)
        assertEquals(8, s.estArrivalPct)
        assertEquals(1, s.stops.size)
        assertEquals(64, s.stops[0].estChargeToPct)
        assertEquals(2, s.chargers.size)
        assertFalse(s.chargers[1].usable)
        assertNull(s.chargers[1].operator)
        assertEquals(listOf("Eco was much slower, so this is the fastest route."), s.notes)
        assertTrue(s.partial)
        assertNull(TripPlan.parseSuggestion(JSONObject("{}")))
    }

    @Test fun readsSavedTrips() {
        val json = JSONObject(
            """{"trips":[{"id":"AAAAAAAAAAAAAAAAAAAAAA","version":3,"status":"picked_up","taken_by":"car","created":1,"updated":2,
              "trip":{"v":1,"name":"Pullman to Othello","origin":null,"destination":{"name":"Othello","lat":46.83,"lon":-119.17},
              "profile":"eco","stops":[{"name":"S","lat":46.9,"lon":-118.4,"charger_id":"bad id","kw":null,"km_from_start":null,"est_arrive_pct":null,"est_charge_to_pct":null}],
              "start_soc_pct":80,"reserve_pct":15,"planned":{"km":231.4,"min":152}}},
              {"id":"BBBBBBBBBBBBBBBBBBBBBB","version":1,"status":"ready","trip":{"v":1,"destination":{"name":"x","lat":999,"lon":0}}}]}""",
        )
        val list = TripPlan.parseSavedList(json)
        assertEquals(1, list.size)
        val t = list[0]
        assertEquals("\"AAAAAAAAAAAAAAAAAAAAAA.3\"", t.etag)
        assertEquals(TripStatus.PickedUp, t.status)
        assertNull(t.origin)
        assertEquals(RouteProfile.Eco, t.profile)
        assertNull(t.stops[0].chargerId)
        assertEquals(152.0, t.plannedMin!!, 0.0)
    }

    @Test fun theSentTripFollowsTheServersList() {
        fun trip(id: String, version: Int, status: String, to: String = "Othello") = TripPlan.parseSaved(JSONObject(
            """{"id":"$id","version":$version,"status":"$status","created":5,"updated":${version * 10},"trip":{"v":1,"destination":{"name":"$to","lat":46.83,"lon":-119.17},
            "stops":[{"name":"Ritzville","lat":47.12,"lon":-118.38,"charger_id":"node/1"}]}}""",
        ))!!
        val sent = trip("A", 2, "ready")
        val taken = trip("A", 3, "started")
        assertEquals(taken, TripPlan.newest(sent, listOf(trip("B", 9, "done"), taken)))
        // An older answer (from before the last send), or a list without it, changes nothing.
        assertEquals(sent, TripPlan.newest(sent, listOf(trip("A", 1, "picked_up"))))
        assertEquals(sent, TripPlan.newest(sent, listOf(trip("B", 9, "done"))))
        // Changed somewhere else: the old version stays, so sending over it is a conflict and not a silent overwrite.
        assertEquals(sent, TripPlan.newest(sent, listOf(trip("A", 3, "ready", to = "Moses Lake"))))
        assertNull(TripPlan.newest(null, listOf(taken)))
    }

    @Test fun statusRules() {
        assertEquals(TripStatus.Unknown, TripStatus.of("taken"))
        assertEquals(TripStatus.Unknown, TripStatus.of(""))
        assertTrue(TripStatus.Ready.canDismiss)
        assertFalse(TripStatus.PickedUp.canDismiss || TripStatus.Started.canDismiss)
        assertTrue(TripStatus.PickedUp.stopOnCar && TripStatus.Started.stopOnCar)
        assertFalse(TripStatus.Ready.stopOnCar)
        assertTrue(TripStatus.Started.settled && TripStatus.Replaced.settled && TripStatus.Dismissed.settled && TripStatus.Done.settled)
        assertFalse(TripStatus.Ready.settled || TripStatus.PickedUp.settled)
    }

    @Test fun readsPlaces() {
        val r = TripPlan.parsePlaces(JSONObject("""{"results":[{"name":"Othello","label":"Othello, WA","lat":46.83,"lon":-119.17,"km":200},
            {"label":"Only a label","lat":1,"lon":2},{"name":"Broken","lat":"x"}]}"""))
        assertEquals(2, r.size)
        assertEquals("Othello", r[0].first.name)
        assertEquals("Othello, WA", r[0].second)
        assertEquals("Only a label", r[1].first.name)
        assertNull(r[1].second)
    }

    @Test fun errorsInPlainKinds() {
        assertEquals(TripError.Kind.Offline, TripPlan.errorOf(0, null).kind)
        assertEquals(TripError.Kind.NotEnabled, TripPlan.errorOf(403, JSONObject("""{"code":"not_enabled","error":"x"}""")).kind)
        assertEquals(TripError.Kind.SignIn, TripPlan.errorOf(401, JSONObject("""{"code":"signin_required"}""")).kind)
        assertEquals(TripError.Kind.Conflict, TripPlan.errorOf(409, JSONObject("""{"code":"version_conflict"}""")).kind)
        assertEquals(TripError.Kind.Limit, TripPlan.errorOf(429, JSONObject()).kind)
        assertEquals(TripError.Kind.Gone, TripPlan.errorOf(404, null).kind)
        val bad = TripPlan.errorOf(400, JSONObject("""{"error":"Pick a destination."}"""))
        assertEquals(TripError.Kind.Invalid, bad.kind)
        assertEquals("Pick a destination.", bad.message)
        assertEquals(TripError.Kind.Other, TripPlan.errorOf(409, JSONObject("""{"code":"bad_state"}""")).kind)
    }

    @Test fun everyPlanStringIsThere() {
        // the planner's wording comes from strings.xml; a few spot checks of the English
        assertEquals("Battery at start: 80%", EnStrings.get(R.string.plan_start_soc, 80))
        assertEquals("A trip can have up to 5 charging stops. Remove one first.", EnStrings.get(R.string.plan_too_many, TripPlan.MAX_STOPS))
        assertEquals("2 charging stops", EnStrings.plural(R.plurals.plan_stops_count, 2, 2))
        assertEquals("No fast chargers listed. Turn off \"Only fast chargers\" to see all.", EnStrings.get(R.string.plan_no_fast))
    }
}
