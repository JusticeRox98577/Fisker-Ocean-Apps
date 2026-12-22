package com.justicemw.oceanlive

import com.justicemw.oceanlive.obd.WRITE_TRIES
import com.justicemw.oceanlive.obd.writeWhenFree
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ElmWriteTest {
    /** Android refuses the first [busy] writes. Returns the outcome and how many times it was asked. */
    private fun write(busy: Int, linkUp: (Int) -> Boolean = { true }): Pair<Boolean, Int> = runBlocking {
        var asked = 0
        val taken = writeWhenFree(linkUp = { linkUp(asked) }) { ++asked > busy }
        taken to asked
    }

    // A command that was taken is never written again: it could be a reset or a fault clear.
    @Test fun takenOnceIsSentOnce() = assertEquals(true to 1, write(busy = 0))

    @Test fun aBusyMomentIsTriedAgain() = assertEquals(true to 3, write(busy = 2))

    @Test fun givesUpWhenItStaysBusy() = assertEquals(false to WRITE_TRIES, write(busy = 100))

    @Test fun stopsWhenTheLinkIsGone() {
        val (taken, asked) = write(busy = 100, linkUp = { asked -> asked < 1 })
        assertFalse(taken)
        assertTrue(asked == 1)
    }
}
