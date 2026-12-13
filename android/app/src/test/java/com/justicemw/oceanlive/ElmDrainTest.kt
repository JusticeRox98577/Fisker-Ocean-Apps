package com.justicemw.oceanlive

import com.justicemw.oceanlive.obd.ElmDrain
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ElmDrainTest {
    @Test fun notDoneBeforeAnyPrompt() {
        val d = ElmDrain(0)
        d.onData("41 0C 1A", 100)
        assertFalse(d.done(1_000))
    }

    @Test fun doneAfterPromptAndQuiet() {
        val d = ElmDrain(0)
        d.onData("STOPPED\r\r>", 100)
        assertFalse(d.done(399))
        assertTrue(d.done(400))
    }

    // ATI's own reply after the STOPPED prompt pushes the quiet spell back: a prompt alone is not enough.
    @Test fun laterDataRestartsQuiet() {
        val d = ElmDrain(0)
        d.onData("STOPPED\r\r>", 100)
        d.onData("ELM327 v1.5", 300)
        assertFalse(d.done(500))
        d.onData("ELM327 v1.5\r\r>", 350)
        assertFalse(d.done(600))
        assertTrue(d.done(650))
    }

    @Test fun givesUpAtTheLimit() {
        val d = ElmDrain(1_000)
        assertFalse(d.done(1_000 + ElmDrain.LIMIT_MS - 1))
        assertTrue(d.done(1_000 + ElmDrain.LIMIT_MS))
    }

    @Test fun neverQuietStillEndsAtTheLimit() {
        val d = ElmDrain(0)
        d.onData(">", 100)
        d.onData("NO DATA", 1_990)
        assertFalse(d.done(1_999))
        assertTrue(d.done(2_000))
    }
}
