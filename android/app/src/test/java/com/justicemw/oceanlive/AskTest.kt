package com.justicemw.oceanlive

import com.justicemw.oceanlive.car.Ask
import com.justicemw.oceanlive.car.AskChat
import com.justicemw.oceanlive.car.AskTurn
import com.justicemw.oceanlive.car.CarState
import com.justicemw.oceanlive.car.FaultScan
import com.justicemw.oceanlive.car.Mode
import com.justicemw.oceanlive.car.ReportReason
import com.justicemw.oceanlive.car.Settings
import com.justicemw.oceanlive.car.Snapshot
import com.justicemw.oceanlive.car.Status
import com.justicemw.oceanlive.obd.Dtc
import com.justicemw.oceanlive.obd.Ecus
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.After
import org.junit.Test

class AskTest {
    private val now = 1_800_000_000_000L

    @After fun emptyChat() = Ask.reset()

    @Test fun answersAreAddedAndFailedQuestionsTakenBackOut() = runBlocking<Unit> {
        Ask.ask(" Range? ") { turns ->
            assertEquals(listOf(AskTurn(true, "Range?")), turns)
            assertTrue(Ask.chat.value.waiting)
            assertNull("one question at a time", Ask.ask("Another?") { error("not sent") })
            Ask.Reply.Answer("About 350 miles", freeLeft = 4)
        }
        assertFalse(Ask.chat.value.waiting)
        assertEquals(listOf("Range?", "About 350 miles"), Ask.chat.value.turns.map { it.text })
        assertEquals(4, Ask.chat.value.freeLeft)

        Ask.ask("And in winter?") { Ask.Reply.Failed(R.string.ask_error_offline) }
        assertFalse(Ask.chat.value.waiting)
        assertEquals(2, Ask.chat.value.turns.size)
        assertEquals("And in winter?", Ask.chat.value.retry)
    }

    @Test fun nothingOfTheChatStaysForTheNextAccount() = runBlocking<Unit> {
        Ask.ask("Mine") { Ask.Reply.Answer("Yours", freeLeft = 1) }
        Ask.reset()
        assertEquals(AskChat(), Ask.chat.value)

        // Signed out while waiting: the chat is free again, and the late answer goes nowhere.
        val late = Ask.ask("Mine again") {
            Ask.reset()
            assertEquals(AskChat(), Ask.chat.value)
            Ask.ask("Next owner's") { turns ->
                assertEquals(listOf(AskTurn(true, "Next owner's")), turns)
                Ask.Reply.Answer("Their answer")
            }
            Ask.Reply.Answer("Late", balanceCents = 500)
        }
        assertNull(late)
        assertEquals(listOf("Next owner's", "Their answer"), Ask.chat.value.turns.map { it.text })
    }

    @Test fun carSummaryHasReadingsAndCodesButNoVin() {
        val state = CarState(
            status = Status.Live, vin = "VCF1ZBU20PG000123", mode = Mode.Charging,
            snapshot = Snapshot(soc = 78.5, packV = 402.1, packA = 25.0, cellMax = 3912.0, cellMin = 3901.0, cellAvg = 3906.0, aux12v = 12.61, time = now - 5 * 60_000),
        )
        val faults = FaultScan(codes = listOf(Dtc("U199701", 0x09, Ecus.BMS), Dtc("B2AAAAA", 0x08, Ecus.BCM)), finishedAt = now - 3 * 3_600_000)
        val text = Ask.carSummary(state, faults, Settings(), now)

        assertFalse("never the VIN", text.contains("VCF1ZBU20PG000123"))
        assertTrue(text.contains("State of charge: 78.5 %"))
        assertTrue(text.contains("Readings taken: 5 min ago (connected now)"))
        assertTrue(text.contains("Car state: charging"))
        assertTrue(text.contains("spread 11 mV"))
        assertTrue(text.contains("12 V battery: 12.61 V"))
        assertTrue(text.contains("Last fault scan: 3 h ago, 1 code(s):"))
        assertTrue(text.contains("- U199701 from BMS (HV battery)"))
        assertFalse("placeholder codes are left out", text.contains("B2AAAAA"))
        assertTrue(text.contains("Owner's units: miles, °F"))
    }

    @Test fun carSummaryWithNothingYet() {
        val text = Ask.carSummary(CarState(), FaultScan(), Settings(useMiles = false, useFahrenheit = false), now)
        assertTrue(text.contains("No readings yet"))
        assertTrue(text.contains("No fault scan in this session."))
        assertTrue(text.contains("Owner's units: km, °C"))
    }

    @Test fun requestBodyMatchesTheProxy() {
        val body = Ask.requestBody("abc-12345", listOf(AskTurn(true, "Hi"), AskTurn(false, "Hello"), AskTurn(true, "B208896?")), "SOC 80 %")
        assertEquals("abc-12345", body.getString("device"))
        val m = body.getJSONArray("messages")
        assertEquals(3, m.length())
        assertEquals("user", m.getJSONObject(0).getString("role"))
        assertEquals("assistant", m.getJSONObject(1).getString("role"))
        assertEquals("B208896?", m.getJSONObject(2).getString("text"))
        assertEquals("SOC 80 %", body.getString("car"))
        assertFalse(Ask.requestBody("abc-12345", listOf(AskTurn(true, "Hi")), null).has("car"))
    }

    @Test fun proxyErrorsBecomeMessages() {
        assertEquals(R.string.ask_error_limit, Ask.errorMessage(429, "rate_limited"))
        assertEquals(R.string.ask_error_budget, Ask.errorMessage(503, "budget"))
        assertEquals(R.string.ask_error_no_answer, Ask.errorMessage(422, "no_answer"))
        assertEquals(R.string.ask_error_server, Ask.errorMessage(502, "upstream"))
        assertEquals(R.string.ask_error_server, Ask.errorMessage(500, null))
    }

    @Test fun answersKeepTheirQuestionIdAsText() {
        val numeric = Ask.reply(200, JSONObject("""{"answer":"Hi","questionId":12345}"""))
        assertEquals("12345", (numeric as Ask.Reply.Answer).questionId)
        val text = Ask.reply(200, JSONObject("""{"answer":"Hi","questionId":"q_9f3a"}"""))
        assertEquals("q_9f3a", (text as Ask.Reply.Answer).questionId)
        assertEquals("9007199254740993", Ask.questionIdIn(JSONObject("""{"questionId":9007199254740993}""")))
        assertNull((Ask.reply(200, JSONObject("""{"answer":"Hi"}""")) as Ask.Reply.Answer).questionId)
        assertNull(Ask.questionIdIn(JSONObject("""{"questionId":null}""")))
        assertNull(Ask.questionIdIn(JSONObject("""{"questionId":""}""")))
        assertNull(Ask.questionIdIn(null))
    }

    @Test fun reportRequestMatchesTheProxy() {
        assertEquals("https://api.example.org/ask/report", Ask.reportUrl("https://api.example.org/ask"))
        assertEquals("https://api.example.org/ask/report", Ask.reportUrl("https://api.example.org/ask/"))
        val body = Ask.reportBody("abc-12345", "42", ReportReason.Offensive, "  rude  ")
        assertEquals("abc-12345", body.getString("device"))
        assertEquals("42", body.getString("questionId"))
        assertEquals("offensive", body.getString("reason"))
        assertEquals("rude", body.getString("note"))
        assertFalse(Ask.reportBody("d", "42", ReportReason.Other, "   ").has("note"))
        assertFalse(Ask.reportBody("d", "42", ReportReason.Other, null).has("note"))
        assertEquals(Ask.MAX_NOTE, Ask.reportBody("d", "42", ReportReason.Wrong, "x".repeat(900)).getString("note").length)
        assertEquals(listOf("offensive", "harmful", "wrong", "other"), ReportReason.entries.map { it.wire })
    }

    @Test fun reportRepliesBecomeMessages() {
        assertEquals(Ask.ReportResult.Sent, Ask.reportResult(200, JSONObject("""{"ok":true}""")))
        assertEquals(Ask.ReportResult.Failed(R.string.ask_report_error_gone), Ask.reportResult(404, JSONObject("""{"error":"not_found"}""")))
        assertEquals(Ask.ReportResult.Failed(R.string.ask_report_error_limit), Ask.reportResult(429, JSONObject("""{"error":"rate_limited"}""")))
        assertEquals(Ask.ReportResult.Failed(R.string.ask_report_error), Ask.reportResult(400, JSONObject("""{"error":"bad_request"}""")))
        assertEquals(Ask.ReportResult.Failed(R.string.ask_error_signin), Ask.reportResult(401, null))
        assertEquals(Ask.ReportResult.Failed(R.string.ask_report_error), Ask.reportResult(500, null))
        assertEquals(Ask.ReportResult.Failed(R.string.ask_report_error), Ask.reportResult(200, JSONObject("{}")))
        assertEquals("Thanks. We'll look at it.", EnStrings.get(R.string.ask_report_thanks))
        assertEquals("Report this answer", EnStrings.get(R.string.ask_report_label))
    }
}
