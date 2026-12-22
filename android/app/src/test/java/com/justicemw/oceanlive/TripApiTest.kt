package com.justicemw.oceanlive

import com.justicemw.oceanlive.car.HttpTransport
import com.justicemw.oceanlive.car.Place
import com.justicemw.oceanlive.car.RouteProfile
import com.justicemw.oceanlive.car.TripApi
import com.justicemw.oceanlive.car.TripError
import com.justicemw.oceanlive.car.TripPlan
import com.justicemw.oceanlive.car.TripStatus
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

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

    @Test fun aTripThatIsGoneIsSentAsANewOne() {
        val old = TripPlan.parseSaved(savedJson(2, "done").getJSONObject("trip"))!!
        reply = { req -> if (req.method == "PUT") TripApi.Response(404, JSONObject().put("error", "Not found."), null) else TripApi.Response(201, savedJson(1, "ready"), null) }
        assertEquals(1, (api.sendOrUpdate(old, JSONObject()) as TripApi.Result.Ok).value.version)
        assertEquals(listOf("PUT", "POST"), sent.map { it.method })
        // Any other failure stays a failure, and nothing is sent twice.
        sent.clear()
        reply = { TripApi.Response(409, JSONObject().put("code", "version_conflict"), null) }
        assertEquals(TripError.Kind.Conflict, (api.sendOrUpdate(old, JSONObject()) as TripApi.Result.Failed).error.kind)
        assertEquals(listOf("PUT"), sent.map { it.method })
        sent.clear()
        reply = { TripApi.Response(201, savedJson(1, "ready"), null) }
        assertTrue(api.sendOrUpdate(null, JSONObject()) is TripApi.Result.Ok)
        assertEquals(listOf("POST"), sent.map { it.method })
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

    @Test fun aStoppedSuggestionEndsAtOnce() {
        ServerSocket(0, 1, InetAddress.getLoopbackAddress()).use { server ->
            val real = TripApi({ "test-token" }, HttpTransport("http://127.0.0.1:${server.localPort}"))
            val stop = TripApi.Stop()
            val reply = CompletableFuture.supplyAsync { real.suggest(JSONObject(), stop) }
            // The server takes the request and never answers.
            server.accept().use { conn ->
                assertTrue(conn.getInputStream().read() >= 0)
                stop.stop()
                assertEquals(TripError.Kind.Offline, (reply.get(10, TimeUnit.SECONDS) as TripApi.Result.Failed).error.kind)
            }
            // Stopped before it began: nothing is sent.
            server.soTimeout = 300
            assertTrue(real.suggest(JSONObject(), stop) is TripApi.Result.Failed)
            assertTrue(runCatching { server.accept() }.isFailure)
        }
    }

    @Test fun deleteSendsIfMatchWhenKnown() {
        reply = { TripApi.Response(200, JSONObject().put("ok", true), null) }
        assertTrue(api.delete("AAAAAAAAAAAAAAAAAAAAAA", null) is TripApi.Result.Ok)
        assertNull(sent.single().headers["If-Match"])
        assertEquals("DELETE", sent.single().method)
    }

    @Test fun deleteAllRemovesEveryTrip() {
        fun trip(id: Char) = savedJson(1, "ready").getJSONObject("trip").put("id", id.toString().repeat(22))
        reply = { req ->
            if (req.method == "GET") TripApi.Response(200, JSONObject().put("trips", JSONArray(listOf(trip('A'), trip('B')))), null)
            else TripApi.Response(200, JSONObject().put("ok", true), null)
        }
        assertTrue(api.deleteAll())
        assertEquals(
            listOf("GET /api/maps/trips", "DELETE /api/maps/trip/" + "A".repeat(22), "DELETE /api/maps/trip/" + "B".repeat(22)),
            sent.map { "${it.method} ${it.path}" },
        )
        assertTrue(sent.none { "If-Match" in it.headers }) // also one the car changed meanwhile
        reply = { TripApi.Response(0, null, null) }
        assertFalse(api.deleteAll())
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
