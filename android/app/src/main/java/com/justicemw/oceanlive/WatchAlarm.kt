package com.justicemw.oceanlive

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.justicemw.oceanlive.car.Car

/**
 * Wakes the phone for the next 12V check while the car sleeps. The app's own timer stands still while
 * the phone's processor sleeps, so on its own the checks would come late or hours apart overnight.
 * Android keeps the phone awake until the broadcast is finished, which [Car.onWatchAlarm] does once the
 * check is over. In the phone's deep sleep Android lets such an alarm through about every 9 minutes at most.
 */
class WatchAlarm : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        Car.init(context)
        val result = goAsync()
        Car.onWatchAlarm { result.finish() }
    }

    companion object {
        /** Replaces any earlier alarm. [at] is a wall-clock time; Android may be a little late, never early. */
        fun schedule(context: Context, at: Long) {
            try {
                context.getSystemService(AlarmManager::class.java)?.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent(context))
            } catch (_: Exception) {
                // Without the alarm the app's own timer still runs whenever the phone is awake.
            }
        }

        fun cancel(context: Context) {
            context.getSystemService(AlarmManager::class.java)?.cancel(intent(context))
        }

        private fun intent(context: Context): PendingIntent = PendingIntent.getBroadcast(
            context, 2, Intent(context, WatchAlarm::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }
}
