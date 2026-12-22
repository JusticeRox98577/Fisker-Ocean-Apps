package com.justicemw.oceanlive.car

/**
 * Small rules for the poll loop and its reconnects, kept apart from [Car] so they can be unit tested.
 */
object PollPolicy {
    /** Commands in a row with no reply at all (not even "NO DATA") before the adapter itself is checked. */
    const val SILENT_COMMANDS = 3

    /** A drive or charge stays open over a dropped link for this long; after that it is closed. */
    const val SESSION_GAP_MS = 5 * 60_000L

    /** True when the adapter may have hung. "NO DATA" doesn't count: that is the adapter saying the car is quiet. */
    fun adapterSilent(silentCommands: Int): Boolean = silentCommands >= SILENT_COMMANDS

    /** Whether the drive or charge from before a dropped link is too old to carry on after reconnecting. */
    fun gapTooLong(lastReading: Long?, now: Long): Boolean = lastReading != null && now - lastReading > SESSION_GAP_MS
}

/**
 * The few reconnects allowed after the adapter drops. The count only starts again after [STEADY_MS] of
 * readings, so an adapter that gives one reading and drops again still runs out of tries.
 */
class ReconnectBudget {
    private var tries = 0
    private var steadySince: Long? = null

    fun reset() {
        tries = 0
        steadySince = null
    }

    /** The car answered a poll at [now]. */
    fun onReading(now: Long) {
        val since = steadySince ?: now.also { steadySince = it }
        if (now - since >= STEADY_MS) tries = 0
    }

    /** The link dropped: how long to wait before trying again, or null to give up. */
    fun next(): Long? {
        steadySince = null
        return SleepPolicy.reconnectDelay(++tries)
    }

    companion object {
        const val STEADY_MS = 60_000L
    }
}

/**
 * Slow values (temperatures, odometer) are kept between their reads, but only for so long:
 * after [MISSES] reads in a row without an answer they go blank instead of passing as fresh.
 */
class SlowValues {
    private val misses = mutableMapOf<String, Int>()

    /** Call after each read of [key]. Returns true when the kept value is too old to show. */
    fun expired(key: String, answered: Boolean): Boolean {
        val count = if (answered) 0 else (misses[key] ?: 0) + 1
        misses[key] = count
        return count >= MISSES
    }

    companion object {
        const val MISSES = 2
    }
}
