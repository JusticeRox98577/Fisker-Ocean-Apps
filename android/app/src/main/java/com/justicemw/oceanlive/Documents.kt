package com.justicemw.oceanlive

import android.content.Context
import android.net.Uri
import java.io.ByteArrayOutputStream
import java.io.InputStream

/** Reading and writing files the owner picked. The file may be in the cloud, so never call these on the main thread. */
object Documents {
    /** The largest description list that is read. Real ones are far under 1 MB; this keeps a file picked by mistake out of memory. */
    const val MAX_IMPORT_BYTES = 8 * 1024 * 1024

    /** Writes [text] over the picked file. False when it couldn't (offline, no space, not allowed). */
    fun write(context: Context, uri: Uri, text: String): Boolean = try {
        val resolver = context.contentResolver
        // "wt" cuts off the end of an older, longer file; plain "w" may leave it there. Not every app offering files knows "wt".
        val out = try { resolver.openOutputStream(uri, "wt") } catch (_: Exception) { resolver.openOutputStream(uri) }
        out?.use { it.write(text.toByteArray()) } != null
    } catch (_: Exception) {
        false
    }

    /** The picked file as text, or null when it can't be read or is over [MAX_IMPORT_BYTES]. */
    fun read(context: Context, uri: Uri): String? = try {
        context.contentResolver.openInputStream(uri)?.use { readUpTo(it, MAX_IMPORT_BYTES) }
    } catch (_: Exception) {
        null
    }

    /** Everything in [input] as text, or null as soon as it turns out to be more than [max] bytes. */
    internal fun readUpTo(input: InputStream, max: Int): String? {
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(64 * 1024)
        while (true) {
            val n = input.read(buffer)
            if (n < 0) return String(out.toByteArray(), Charsets.UTF_8)
            if (out.size() + n > max) return null
            out.write(buffer, 0, n)
        }
    }
}
