package com.justicemw.oceanlive

import com.justicemw.oceanlive.car.Place
import com.justicemw.oceanlive.car.RouteProfile
import com.justicemw.oceanlive.car.TripApi
import com.justicemw.oceanlive.car.TripError
import com.justicemw.oceanlive.car.TripPlan
import com.justicemw.oceanlive.car.TripStatus
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TripApiTest {
    private val sent = mutableListOf<TripApi.Request>()
    private var reply: (TripApi.Request) -> TripApi.Response = { TripApi.Response(200, JSONObject(), null) }
    private val api = TripApi({ "test-token" }) { req -> sent += req; reply(req) }

    private fun savedJson(version: Int, status: String) = JSONObject(
        """{"trip":{"id":"AAAAAAAAAAAAAAAAAAAAAA","version":$version,"status":"$status","created":1,"updated":2,
           "trip":{"v":1,"name":"To Othello","origin":null,"destination":{"name":"Othello","lat":46.83,"lon":-119.17},
           "profile":"fastest","stops":[],"start_soc_pct":80,"reserve_pct":15,"planned":null}}}""",
    )

    @Test fun sendsTheSessionAsBearerAndTheTripAsJson() {
        reply = { TripApi.Response(201, savedJson(1, "ready"), "\"AAAAAAAAAAAAAAAAAAAAAA.1\"") }
        val trip = TripPlan.buildTrip(null, Place("Othello", 46.83, -119.17), RouteProfile.Fastest, emptyList(), 80, 15, null, null)
        val r = api.send(trip) as TripApi.Result.Ok
        assertEquals(TripStatus.Ready, r.value.status)
        val req = sent.single()
        assertEquals("POST", req.method)
        assertEquals("/api/maps/trip", req.path)
        assertEquals("Bearer test-token", req.headers["Authorization"])
        assertTrue(req.headers["Content-Type"]!!.startsWith("application/json"))
        assertEquals("Othello", JSONObject(req.body!!).getJSONObject("destination").getString("name"))
    }

    @Test fun editsUseIfMatchAndAConflictBringsTheServersCopy() {
        reply = { TripApi.Response(409, JSONObject().put("code", "version_conflict").put("error", "changed").put("trip", savedJson(4, "started").getJSONObject("trip")), null) }
        val r = api.update("AAAAAAAAAAAAAAAAAAAAAA", "\"AAAAAAAAAAAAAAAAAAAAAA.2\"", JSONObject()) as TripApi.Result.Failed
        assertEquals(TripError.Kind.Conflict, r.error.kind)
        assertEquals(4, TripApi.conflictCopy(r.body)!!.version)
        val req = sent.single()
        assertEquals("PUT", req.method)
        assertEquals("/api/maps/trip/AAAAAAAAAAAAAAAAAAAAAA", req.path)
        assertEquals("\"AAAAAAAAAAAAAAAAAAAAAA.2\"", req.headers["If-Match"])
    }

    @Test fun statusChecksUseIfNoneMatch() {
        reply = { TripApi.Response(304, null, "\"AAAAAAAAAAAAAAAAAAAAAA.1\"") }
        assertEquals(TripApi.Result.NotModified, api.get("AAAAAAAAAAAAAAAAAAAAAA", "\"AAAAAAAAAAAAAAAAAAAAAA.1\""))
        assertEquals("\"AAAAAAAAAAAAAAAAAAAAAA.1\"", sent.single().headers["If-None-Match"])
    }

    @Test fun dismissPostsTheState() {
        reply = { TripApi.Response(200, savedJson(2, "dismissed"), null) }
        val r = api.dismiss("AAAAAAAAAAAAAAAAAAAAAA", "\"AAAAAAAAAAAAAAAAAAAAAA.1\"") as TripApi.Result.Ok
        assertEquals(TripStatus.Dismissed, r.value.status)
        val req = sent.single()
        assertEquals("/api/maps/trip/AAAAAAAAAAAAAAAAAAAAAA/state", req.path)
        assertEquals("dismissed", JSONObject(req.body!!).getString("state"))
        assertEquals("phone", JSONObject(req.body!!).getString("device"))
    }

    @Test fun searchEncodesTheTextAndSendsNear() {
        reply = { TripApi.Response(200, JSONObject("""{"results":[]}"""), null) }
        api.search(" Othello & Co ", Place("x", 46.731234, -117.179876))
        assertEquals("/api/maps/geocode?q=Othello+%26+Co&limit=5&near=46.7312,-117.1799", sent.single().path)
    }

    @Test fun suggestWaitsLongerThanOtherCalls() {
        reply = { TripApi.Response(200, JSONObject("""{"route":{"km":1,"min":2,"polyline":""}}"""), null) }
        assertTrue(api.suggest(JSONObject()) is TripApi.Result.Ok)
        assertTrue(sent.single().timeoutMs >= 60_000)
    }

    @Test fun deleteSendsIfMatchWhenKnown() {
        reply = { TripApi.Response(200, JSONObject().put("ok", true), null) }
        assertTrue(api.delete("AAAAAAAAAAAAAAAAAAAAAA", null) is TripApi.Result.Ok)
        assertNull(sent.single().headers["If-Match"])
        assertEquals("DELETE", sent.single().method)
    }

    @Test fun signedOutSendsNothing() {
        val none = TripApi({ null }) { req -> sent += req; TripApi.Response(200, JSONObject(), null) }
        val r = none.recent() as TripApi.Result.Failed
        assertEquals(TripError.Kind.SignIn, r.error.kind)
        assertTrue(sent.isEmpty())
    }

    @Test fun noConnectionAndBadAnswers() {
        reply = { TripApi.Response(0, null, null) }
        assertEquals(TripError.Kind.Offline, (api.recent() as TripApi.Result.Failed).error.kind)
        reply = { TripApi.Response(200, null, null) }
        assertEquals(TripError.Kind.Other, (api.suggest(JSONObject()) as TripApi.Result.Failed).error.kind)
        reply = { TripApi.Response(403, JSONObject().put("code", "not_enabled"), null) }
        assertEquals(TripError.Kind.NotEnabled, (api.recent() as TripApi.Result.Failed).error.kind)
    }
}
