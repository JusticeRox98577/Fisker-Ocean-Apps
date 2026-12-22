package com.justicemw.oceanlive

import com.justicemw.oceanlive.car.TripApi
import com.justicemw.oceanlive.car.TripStop
import com.justicemw.oceanlive.ui.PlanState
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.HttpURLConnection
import java.net.URL

/** What "Plan a trip" holds: one plan at a time, a failed change undone, nothing left hanging. */
class PlanStateTest {
    private val a = TripStop("node/1", "Ritzville", 47.12, -118.38)
    private val b = TripStop("node/2", "Moses Lake", 47.13, -119.28)

    @Test fun quickChangesAskOnceForTheLatest() = runBlocking {
        val p = PlanState(this)
        val asked = mutableListOf<Int>()
        for (soc in listOf(70, 60, 40)) p.startPlan(withStops = soc == 40, wait = 60, TripApi.Stop()) { asked += soc; p.planDone(true, soc, 15) }
        assertTrue(p.planning)
        assertTrue(p.planningStops)
        assertEquals(emptyList<Int>(), asked)
        delay(300)
        assertEquals(listOf(40), asked)
        assertFalse(p.planning)
    }

    @Test fun aNewPlanEndsTheOneOnItsWay() = runBlocking {
        val p = PlanState(this)
        val closed = CompletableDeferred<Unit>()
        val conn = object : HttpURLConnection(URL("http://127.0.0.1/")) {
            override fun connect() {}
            override fun disconnect() { closed.complete(Unit) }
            override fun usingProxy() = false
        }
        val onItsWay = CompletableDeferred<Unit>()
        var oldAnswer = false
        val stop = TripApi.Stop()
        p.startPlan(withStops = false, wait = 0, stop) { stop.opened(conn); onItsWay.complete(Unit); delay(60_000); oldAnswer = true }
        withTimeout(5_000) { onItsWay.await() }
        val answered = CompletableDeferred<Unit>()
        p.startPlan(withStops = false, wait = 0, TripApi.Stop()) { p.planDone(true, 80, 15); answered.complete(Unit) }
        withTimeout(5_000) { closed.await(); answered.await() }
        assertFalse(p.planning)
        assertFalse(oldAnswer)
    }

    @Test fun aChangeThatCouldNotBePlannedIsUndone() = runBlocking {
        val p = PlanState(this)
        // The first plan failed: there is nothing to go back to.
        p.startSoc = 90
        p.planDone(false, 90, 15)
        assertFalse(p.undoChange())
        assertEquals(90, p.startSoc)

        p.stops = listOf(a, b); p.startSoc = 80; p.reserve = 15
        p.planDone(true, 80, 15)
        // Two changes before the answer: both go.
        p.stops = listOf(a); p.custom = true; p.startSoc = 40; p.swapIndex = 0
        p.planDone(false, 40, 15)
        assertTrue(p.undoChange())
        assertEquals(listOf(a, b), p.stops)
        assertFalse(p.custom)
        assertEquals(80, p.startSoc)
        assertEquals(-1, p.swapIndex)
        assertFalse(p.undoChange())

        // Another route: the old plan is gone, so nothing of it comes back.
        p.clearResult()
        assertFalse(p.undoChange())
        assertEquals(emptyList<TripStop>(), p.stops)
    }

    @Test fun anotherAccountEndsWhatIsRunning() = runBlocking {
        val p = PlanState(this)
        var answered = false
        p.sending = true
        p.mapFailed = true
        p.scope.launch { delay(100); answered = true }
        p.startPlan(withStops = false, wait = 100, TripApi.Stop()) { answered = true }
        p.reset()
        assertFalse(p.sending)
        assertFalse(p.planning)
        assertFalse(p.mapFailed)
        delay(300)
        assertFalse(answered)
    }
}
