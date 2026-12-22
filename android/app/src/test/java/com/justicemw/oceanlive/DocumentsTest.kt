package com.justicemw.oceanlive

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.InputStream

class DocumentsTest {
    @Test fun readsTheWholeFile() {
        val text = "U007300,Bus off é\n".repeat(20_000) // more than one buffer
        assertEquals(text, Documents.readUpTo(ByteArrayInputStream(text.toByteArray()), Documents.MAX_IMPORT_BYTES))
        assertEquals("", Documents.readUpTo(ByteArrayInputStream(ByteArray(0)), 10))
    }

    @Test fun theLimitItselfStillFits() {
        assertEquals("1234567890", Documents.readUpTo(ByteArrayInputStream("1234567890".toByteArray()), 10))
        assertNull(Documents.readUpTo(ByteArrayInputStream("12345678901".toByteArray()), 10))
    }

    @Test fun stopsReadingAHugeFile() {
        var given = 0L
        val endless = object : InputStream() {
            override fun read(): Int = 0
            override fun read(b: ByteArray, off: Int, len: Int): Int = len.also { given += it }
        }
        assertNull(Documents.readUpTo(endless, 1_000_000))
        assertTrue("read $given bytes", given < 1_200_000)
    }
}
