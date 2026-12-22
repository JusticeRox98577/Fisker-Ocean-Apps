package com.justicemw.oceanlive

import com.justicemw.oceanlive.car.EULA_VERSION
import com.justicemw.oceanlive.car.EntryKind
import com.justicemw.oceanlive.car.HistoryEntry
import com.justicemw.oceanlive.car.HistoryStore
import com.justicemw.oceanlive.car.Settings
import com.justicemw.oceanlive.car.V12Log
import com.justicemw.oceanlive.car.V12Mode
import com.justicemw.oceanlive.car.V12Sample
import com.justicemw.oceanlive.car.V12Store
import com.justicemw.oceanlive.ui.EULA_TEXT
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.security.MessageDigest

/** What the app keeps on the phone, and how it survives a full or failing storage. */
class StoreTest {
    @get:Rule val folder = TemporaryFolder()
    private val dir: File get() = folder.root
    private val t0 = 1_700_000_000_000L
    private fun charge(t: Long, incomplete: Boolean = false) =
        HistoryEntry(EntryKind.Charge, t, t + 3_600_000, 20.0, 70.0, 50.0, incomplete = incomplete)

    @Test fun historyRoundTrip() {
        val store = HistoryStore(dir)
        val list = listOf(charge(t0), charge(t0 + 86_400_000, incomplete = true))
        store.save(list)
        assertEquals(list, HistoryStore(dir).load())
    }

    @Test fun oneBadEntryDoesntLoseTheRest() {
        val text = HistoryStore.encode(listOf(charge(t0), charge(t0 + 1)))
        assertEquals(2, HistoryStore.decode(text.replaceFirst("[", "[null,7,{},")).size)
    }

    @Test fun aBrokenHistoryFileIsSetAsideNotOverwritten() {
        val half = HistoryStore.encode(listOf(charge(t0), charge(t0 + 1))).dropLast(20)
        File(dir, "history.json").writeText(half)
        val store = HistoryStore(dir)
        assertTrue(store.load().isEmpty())
        store.save(listOf(charge(t0 + 2)))
        assertEquals(half, File(dir, "history.json.bad").readText())
        assertEquals(listOf(charge(t0 + 2)), store.load())
        // "Clear history" clears that copy too
        store.save(emptyList())
        assertFalse(File(dir, "history.json.bad").exists())
    }

    @Test fun v12ReadingsSurviveWhenTrimmingCantBeSaved() {
        val old = V12Sample(t0 - V12Log.KEEP_MS - 2 * 86_400_000L, 12.5, V12Log.SOURCE_PORT, V12Mode.Parked)
        val recent = V12Sample(t0 - 60_000, 12.6, V12Log.SOURCE_PORT, V12Mode.Parked)
        File(dir, "v12.log").writeText(listOf(old, recent).joinToString("") { V12Log.encode(it) + "\n" })
        File(dir, "v12.log.tmp").mkdir() // writing the shorter file fails
        assertEquals(listOf(recent.time), V12Store(dir).load(t0).map { it.time })
    }

    @Test fun aNewSecurityAgreementIsAskedAgain() {
        assertFalse(Settings.eulaCurrent(0, legacy = false))
        assertTrue(Settings.eulaCurrent(0, legacy = true, current = 1)) // accepted in an older app version
        assertTrue(Settings.eulaCurrent(2, legacy = false, current = 2))
        assertFalse(Settings.eulaCurrent(0, legacy = true, current = 2))
        assertFalse(Settings.eulaCurrent(1, legacy = false, current = 2))
    }

    /** Changed the agreement? Raise EULA_VERSION, so everyone is asked again, and put both new values here. */
    @Test fun theSecurityAgreementOnlyChangesWithItsVersion() {
        val sha = MessageDigest.getInstance("SHA-256").digest(EULA_TEXT.toByteArray()).joinToString("") { "%02x".format(it) }
        assertEquals(1 to "afb48302dd39ed0a12d954b976e58e33d72770bcab906333780ae33a9ece53f0", EULA_VERSION to sha)
    }
}
